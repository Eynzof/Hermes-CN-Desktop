import { markVersionRequest } from "./startup-perf";
import { runtime } from "./runtime";
import { isLoopbackHttpOrigin } from "./browser-companion";
import { DESKTOP_VERSION, EXPECTED_BACKEND_VERSION } from "./build-info";
import {
  expectedCoreSeriesLabel,
  externalCoreSeriesForDesktop,
  isDesktopCoreCompatible,
} from "./version-compatibility";
import type { ConnectionMode } from "@hermes/protocol";

export interface BackendVersionInfo {
  version: string;
  name?: string;
}

export type BackendRecoveryReason =
  | "managed-runtime-offline"
  | "managed-backend-unreachable"
  | "external-backend-unreachable"
  | "external-backend-auth-required"
  | "external-backend-incompatible"
  | "external-backend-version-unavailable";

export type VersionCheckState =
  | { kind: "unchecked" }
  | { kind: "deferred"; reason: BackendRecoveryReason; detail?: string }
  | { kind: "ok"; backendVersion: string }
  | { kind: "mismatch"; backendVersion: string; expectedVersion: string; seriesMismatch: boolean }
  | { kind: "unavailable"; reason: string };

export interface VersionCheckOptions {
  connectionMode?: ConnectionMode;
  expectedVersion?: string;
  startup?: boolean;
}

let state: VersionCheckState = { kind: "unchecked" };
let generation = 0;
let pendingCheck: Promise<VersionCheckState> | null = null;

/**
 * Kernel version recorded from the managed runtime install record (set by the
 * runtime hooks). In managed mode this is an integrity check: the running Core
 * must match its install record exactly. Desktop↔Core product compatibility is
 * evaluated separately through compatibility/desktop-core.json.
 */
let runtimeKernelVersion: string | null = null;

export function recordRuntimeKernelVersion(version: string | null | undefined): void {
  runtimeKernelVersion = version?.trim() || null;
}

/** The backend version the frontend currently expects to connect to. */
export function expectedBackendVersion(): string {
  return runtimeKernelVersion ?? EXPECTED_BACKEND_VERSION;
}

export function getVersionCheckState(): VersionCheckState {
  return state;
}

export function resetVersionCheck(): void {
  generation += 1;
  pendingCheck = null;
  state = { kind: "unchecked" };
  runtimeKernelVersion = null;
}

/**
 * Allow the recovery UI to mount while the user has explicitly stopped or
 * uninstalled the managed runtime. Runtime control results reset this state
 * before a subsequently started backend can serve REST or WebSocket traffic.
 */
export function deferBackendVersionCheckForOfflineRuntime(): void {
  generation += 1;
  pendingCheck = null;
  state = { kind: "deferred", reason: "managed-runtime-offline" };
}

function isDevBypassEnabled(): boolean {
  try {
    return import.meta.env.DEV === true && import.meta.env.VITE_HERMES_SKIP_VERSION_CHECK === "1";
  } catch {
    return false;
  }
}

function parseBackendVersion(data: unknown): BackendVersionInfo {
  if (!data || typeof data !== "object" || typeof (data as { version?: unknown }).version !== "string") {
    throw new Error("内核版本响应缺少版本号");
  }
  return data as BackendVersionInfo;
}

class BackendVersionHttpError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`HTTP ${status}: ${body}`);
  }
}

function isExternalConnection(mode: ConnectionMode | undefined): boolean {
  return mode === "local" || mode === "remote";
}

function isCompatibleExternalVersion(actual: string): boolean {
  // Preserve versions already accepted by the original Core matrix, including
  // community build suffixes; only the newly added external series is strict.
  if (isDesktopCoreCompatible(DESKTOP_VERSION, actual)) return true;
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(actual);
  return parts !== null
    && externalCoreSeriesForDesktop(DESKTOP_VERSION).includes(`${Number(parts[1])}.${Number(parts[2])}`);
}

function ipcErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isExternalBackendUnreachable(error: unknown): boolean {
  const code = ipcErrorCode(error);
  if (code === "dashboard_unreachable") return true;

  // reqwest reports a response timeout as api_proxy/proxy_error rather than a
  // connect error. It is still an unreachable target from the recovery UI's
  // perspective, while all other proxy errors remain strict.
  return code === "proxy_error"
    && error instanceof Error
    && (error.message.includes("Request timed out") || error.message.includes("请求超时"));
}

/**
 * Fetch /api/version without going through the compatibility-gated transport
 * helper. Tauri must use its Rust HTTP proxy: release WebViews load from a
 * custom protocol origin (`hermesui:` on macOS/Linux and
 * `http://hermesui.localhost` on Windows), so a native browser fetch would be
 * rejected by the dashboard's intentionally narrow localhost CORS policy.
 */
async function fetchVersionEndpoint(path: string, apiBaseUrl?: string): Promise<BackendVersionInfo> {
  if (runtime.platform === "tauri") {
    const request = window.hermesDesktop?.request;
    if (!request) {
      throw new Error("desktop IPC bridge unavailable");
    }
    const response = await request({ path, method: "GET" });
    if (!response.ok) {
      throw new BackendVersionHttpError(response.status, response.body);
    }
    return parseBackendVersion(JSON.parse(response.body));
  }

  const url = apiBaseUrl
    ? `${apiBaseUrl.replace(/\/$/, "")}${path}`
    : runtime.getApiUrl(path);
  const response = await fetch(url);
  if (!response.ok) {
    throw new BackendVersionHttpError(response.status, await response.text());
  }
  return parseBackendVersion(await response.json());
}

async function fetchBackendVersion(apiBaseUrl: string | undefined, external: boolean): Promise<BackendVersionInfo> {
  const started = performance.now();
  try {
    const info = await fetchVersionEndpoint("/api/version", apiBaseUrl);
    markVersionRequest(performance.now() - started);
    return info;
  } catch (error) {
    if ((error as Error | null)?.name !== "AbortError") markVersionRequest(performance.now() - started);
    // Official CLI 0.21/0.22 exposes version on /api/status instead. Only a
    // missing route on an attached server selects this documented contract;
    // authentication errors and managed runtime integrity failures stay strict.
    if (external && error instanceof BackendVersionHttpError && error.status === 404) {
      return fetchVersionEndpoint("/api/status", apiBaseUrl);
    }
    throw error;
  }
}

async function checkBackendVersion(
  apiBaseUrl?: string,
  options: VersionCheckOptions = {},
): Promise<VersionCheckState> {
  let state: VersionCheckState;
  const external = isExternalConnection(options.connectionMode ?? runtime.getConnectionMode());
  // A managed install record must not constrain a separately managed server.
  const exactExpected = options.expectedVersion
    ?? (external ? null : runtimeKernelVersion);
  const expected = exactExpected
    ?? (external
      ? externalCoreSeriesForDesktop(DESKTOP_VERSION).map((series) => `${series}.x`).join(" / ")
      : expectedCoreSeriesLabel(DESKTOP_VERSION))
    ?? EXPECTED_BACKEND_VERSION;
  if (runtime.platform === "web") {
    // Web/browser-companion mode: no managed runtime; skip the gate.
    state = { kind: "ok", backendVersion: "web" };
    return state;
  }

  if (isDevBypassEnabled()) {
    state = { kind: "ok", backendVersion: expected };
    return state;
  }

  try {
    const info = await fetchBackendVersion(apiBaseUrl, external);
    const versionMismatch = exactExpected !== null
      ? info.version !== exactExpected
      : false;
    const seriesMismatch = external
      ? !isCompatibleExternalVersion(info.version)
      : !isDesktopCoreCompatible(DESKTOP_VERSION, info.version);
    if (versionMismatch || seriesMismatch) {
      if (external) {
        return {
          kind: "deferred",
          reason: "external-backend-incompatible",
          detail: `内核版本为 ${info.version}，当前界面需要 ${expected}。`,
        };
      }
      state = {
        kind: "mismatch",
        backendVersion: info.version,
        expectedVersion: expected,
        seriesMismatch,
      };
      return state;
    }
    state = { kind: "ok", backendVersion: info.version };
    return state;
  } catch (error) {
    if (external) {
      if (error instanceof BackendVersionHttpError && (error.status === 401 || error.status === 403)) {
        state = { kind: "deferred", reason: "external-backend-auth-required" };
        return state;
      }
      if (isExternalBackendUnreachable(error)) {
        state = { kind: "deferred", reason: "external-backend-unreachable" };
        return state;
      }
      return {
        kind: "deferred",
        reason: "external-backend-version-unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    if (options.startup && apiBaseUrl && isLoopbackHttpOrigin(apiBaseUrl)) {
      const code = ipcErrorCode(error);
      const details = (error as { details?: { timeout?: boolean } } | null)?.details;
      if (code === "dashboard_unreachable" || (code === "proxy_error" && details?.timeout === true)) {
        return { kind: "deferred", reason: "managed-backend-unreachable" };
      }
    }
    state = {
      kind: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
    return state;
  }
}

export async function verifyBackendVersion(
  apiBaseUrl?: string,
  options: VersionCheckOptions = {},
): Promise<VersionCheckState> {
  const startedGeneration = generation;
  const result = await checkBackendVersion(apiBaseUrl, options);
  // A stopped/replaced backend invalidates in-flight probes from its predecessor.
  if (generation === startedGeneration) state = result;
  return state;
}

export async function ensureBackendCompatible(): Promise<void> {
  while (state.kind === "unchecked" || state.kind === "unavailable") {
    if (!pendingCheck) {
      const check = verifyBackendVersion(undefined, { connectionMode: runtime.getConnectionMode() });
      pendingCheck = check;
      void check.finally(() => { if (pendingCheck === check) pendingCheck = null; });
    }
    await pendingCheck;
    if (state.kind !== "unchecked") break;
  }
  assertCompatible();
}

async function fatalErrorAndExit(title: string, message: string): Promise<never> {
  if (runtime.platform === "tauri" && window.hermesDesktop?.fatalErrorAndExit) {
    await window.hermesDesktop.fatalErrorAndExit({ title, message });
  } else {
    // Fallback for web/dev/non-Tauri contexts.
    if (typeof window.alert === "function") {
      window.alert(`${title}\n\n${message}`);
    }
    if (typeof window.close === "function") {
      window.close();
    }
  }
  // Defensive: if the dialog/close did not terminate the process, throw.
  throw new Error(`${title}: ${message}`);
}

export function assertCompatible(): void {
  if (state.kind === "ok" || state.kind === "deferred") return;

  // Web/browser-companion mode has no managed runtime; skip the gate.
  if (runtime.platform === "web") {
    state = { kind: "ok", backendVersion: "web" };
    return;
  }

  if (state.kind === "mismatch") {
    const expectation = state.seriesMismatch
      ? `当前桌面端兼容的内核版本：${expectedCoreSeriesLabel(DESKTOP_VERSION) ?? "未声明"}`
      : `内核安装记录中的版本：${state.expectedVersion}`;
    const message =
      `界面与内核版本不匹配。\n${expectation}\n` +
      `内核实际版本：${state.backendVersion}\n\n` +
      `请把桌面端升级到与内核匹配的版本，或重新安装内置内核。`;
    void fatalErrorAndExit("版本不匹配", message);
    throw new Error(`backend version mismatch: expected ${state.expectedVersion}, got ${state.backendVersion}`);
  }

  if (state.kind === "unavailable") {
    // A stopped or restarting Core is recoverable; background requests must
    // never terminate the desktop shell while its lifecycle UI is operating.
    throw new Error(`backend version unavailable: ${state.reason}`);
  }

  throw new Error("尚未完成内核版本校验");
}
